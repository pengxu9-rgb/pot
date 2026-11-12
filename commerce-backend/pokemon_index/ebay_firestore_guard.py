"""Server-private indexed admission against an independently preserved ledger.

Only candidate typed HMACs are read. A snapshot is an observation within its
deadline, not a deletion certificate or proof against restoring this database.
"""
from dataclasses import dataclass
from datetime import datetime
import base64
import hashlib
import hmac
import json
import re
import threading
import time
import weakref

from .ebay_deletion_guard import (Binding, SharedDeletionGuard, DeletionGuardError, _WeakSnapshot, _ReadCredentials,
    _fail, _key, _number, _transport, identity_key_id, HEX, IDENTITY_SCHEMA,
    FIRESTORE_DATABASE, FIRESTORE_DOCUMENTS)

CONTROL_PATH = 'potEbayDeletionControl/head'
INDEX_ROOT = 'potEbayDeletionIdentities/'
RECEIPT_ROOT = 'potEbayDeletionReceipts/'
CONTROL_SCHEMA = 'pot.ebay-firestore-control.v1'
INDEX_SCHEMA = 'pot.ebay-firestore-identity.v1'
RECEIPT_SCHEMA = 'pot.ebay-firestore-receipt.v1'
KINDS = {'userId', 'username', 'eiasToken'}
MAX_TIME = 4102444800000


def firestore_binding(database=FIRESTORE_DATABASE):
    if database != FIRESTORE_DATABASE:
        _fail('ebay_deletion_guard_configuration')
    value = ['pot.ebay-firestore-store.v1', database]
    return hashlib.sha256(json.dumps(value, separators=(',', ':')).encode('ascii')).hexdigest()


def _timestamp(value):
    if (not isinstance(value, str) or re.fullmatch(
            r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})', value) is None):
        return False
    try:
        datetime.fromisoformat(value.replace('Z', '+00:00'))
        return True
    except ValueError:
        return False


def _control(value, key_id, binding):
    if (type(value) is not dict or set(value) != {'schema', 'identitySchema', 'identityKeyId', 'storeBinding', 'epoch', 'restoreEpoch', 'mode'}
            or value['schema'] != CONTROL_SCHEMA or value['identitySchema'] != IDENTITY_SCHEMA
            or value['identityKeyId'] != key_id or value['storeBinding'] != binding
            or type(value['epoch']) is not int or not 0 <= value['epoch'] <= 9007199254740991
            or type(value['restoreEpoch']) is not int or not 0 <= value['restoreEpoch'] <= 9007199254740991
            or value['mode'] not in ('open', 'closed', 'replay')):
        _fail('ebay_deletion_firestore_control_invalid')
    if value['mode'] != 'open':
        _fail('ebay_deletion_restore_blocked')
    return value


def decode_fields(fields, depth=0):
    if type(fields) is not dict or len(fields) > 64 or depth > 8:
        _fail('ebay_deletion_firestore_value_invalid')
    def value(item):
        if type(item) is not dict or len(item) != 1:
            _fail('ebay_deletion_firestore_value_invalid')
        if 'nullValue' in item and item['nullValue'] is None:
            return None
        if 'stringValue' in item and isinstance(item['stringValue'], str) and len(item['stringValue'].encode('utf-8')) <= 16384:
            return item['stringValue']
        if 'booleanValue' in item and type(item['booleanValue']) is bool:
            return item['booleanValue']
        integer = item.get('integerValue')
        if isinstance(integer, str) and re.fullmatch(r'-?(?:0|[1-9][0-9]{0,15})', integer) is not None and abs(int(integer)) <= 9007199254740991:
            return int(integer)
        array = item.get('arrayValue')
        if type(array) is dict and not array:
            return []  # ProtoJSON omits an empty repeated `values` field.
        if type(array) is dict and set(array) == {'values'} and type(array['values']) is list and len(array['values']) <= 4096 and depth < 8:
            return [decode_fields({'x': row}, depth + 1)['x'] for row in array['values']]
        mapping = item.get('mapValue')
        if type(mapping) is dict and not mapping:
            return {}  # ProtoJSON also omits an empty map `fields` field.
        if type(mapping) is dict and set(mapping) == {'fields'}:
            return decode_fields(mapping['fields'], depth + 1)
        _fail('ebay_deletion_firestore_value_invalid')
    if any(not isinstance(k, str) or re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,63}', k) is None for k in fields):
        _fail('ebay_deletion_firestore_value_invalid')
    return {name: value(item) for name, item in fields.items()}


class FirestoreReader(_ReadCredentials):
    """Read-only REST transactions, metadata ADC only, fixed independent DB."""
    def __init__(self, key, database=FIRESTORE_DATABASE, *, io=_transport, clock=time.monotonic):
        self._key_id, self.database = identity_key_id(key), database
        self.binding = firestore_binding(database)
        super().__init__(io=io, clock=clock)

    def _rpc(self, method, value, deadline):
        if method not in ('beginTransaction', 'batchGet', 'rollback'):
            _fail('ebay_deletion_guard_scope')
        body = json.dumps(value, separators=(',', ':'), allow_nan=False).encode('utf-8')
        if len(body) > 65536:
            _fail('ebay_deletion_firestore_request_invalid')
        token = self._auth(deadline)
        status, result = self.io('https://firestore.googleapis.com' + FIRESTORE_DOCUMENTS + ':' + method,
            headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
            timeout=self._remaining(deadline), method='POST', body=body)
        self._remaining(deadline)
        if status != 200:
            _fail('ebay_deletion_firestore_unavailable')
        return result

    def _documents(self, paths, transaction, deadline):
        result = {}
        for offset in range(0, len(paths), 50):
            names = [self.database + '/documents/' + path for path in paths[offset:offset + 50]]
            data = self._rpc('batchGet', {'documents': names, 'transaction': transaction}, deadline)
            if type(data) is not list or len(data) != len(names):
                _fail('ebay_deletion_firestore_batch_incomplete')
            seen = set()
            for item in data:
                if (type(item) is not dict or set(item) - {'found', 'missing', 'readTime', 'transaction'}
                        or ('found' in item) == ('missing' in item)
                        or 'readTime' in item and not _timestamp(item['readTime'])
                        or 'transaction' in item and item['transaction'] != transaction):
                    _fail('ebay_deletion_firestore_batch_invalid')
                row = None
                if 'found' in item:
                    document = item['found']
                    if (type(document) is not dict or set(document) - {'name', 'fields', 'createTime', 'updateTime'}
                            or not isinstance(document.get('name'), str) or not _timestamp(document.get('updateTime'))
                            or 'createTime' in document and not _timestamp(document['createTime'])):
                        _fail('ebay_deletion_firestore_document_invalid')
                    name = document['name']
                    row = {'value': decode_fields(document.get('fields', {})), 'updateTime': document['updateTime']}
                else:
                    name = item['missing']
                if not isinstance(name, str) or name not in names or name in seen:
                    _fail('ebay_deletion_firestore_batch_invalid')
                seen.add(name)
                result[name[len(self.database + '/documents/'):]] = row
            if len(seen) != len(names):
                _fail('ebay_deletion_firestore_batch_incomplete')
        return result

    def lookup(self, queries, deadline):
        transaction = None
        try:
            if type(queries) is not list or len(queries) > 4096:
                _fail('ebay_deletion_firestore_request_invalid')
            keys = set()
            for query in queries:
                if (type(query) is not dict or set(query) != {'kind', 'hash'} or query['kind'] not in ('userId', 'username', 'eiasToken')
                        or not isinstance(query['hash'], str) or HEX.fullmatch(query['hash']) is None):
                    _fail('ebay_deletion_firestore_request_invalid')
                pair = query['kind'], query['hash']
                if pair in keys:
                    _fail('ebay_deletion_firestore_request_invalid')
                keys.add(pair)
            read_end = deadline - 0.2  # Reserve bounded time for ending this read-only transaction.
            begin = self._rpc('beginTransaction', {'options': {'readOnly': {}}}, read_end)
            if type(begin) is not dict or set(begin) != {'transaction'} or not isinstance(begin['transaction'], str) or not 1 <= len(begin['transaction']) <= 8192:
                _fail('ebay_deletion_firestore_transaction_invalid')
            try:
                encoded = base64.b64decode(begin['transaction'], validate=True)
                if base64.b64encode(encoded).decode() != begin['transaction']:
                    _fail('ebay_deletion_firestore_transaction_invalid')
            except ValueError:
                _fail('ebay_deletion_firestore_transaction_invalid')
            transaction = begin['transaction']
            paths = [INDEX_ROOT + self._key_id + '.' + query['kind'] + '.' + query['hash'] for query in queries]
            rows = self._documents([CONTROL_PATH, *paths], transaction, read_end)
            head = rows[CONTROL_PATH]
            if head is None:
                _fail('ebay_deletion_firestore_control_invalid')
            control = _control(head['value'], self._key_id, self.binding)
            matches = []
            for query, path in zip(queries, paths):
                row = rows[path]
                if row is None:
                    continue
                index = row['value']
                if (set(index) != {'schema', 'identitySchema', 'identityKeyId', 'storeBinding', 'kind', 'hash', 'userIdHash', 'receiptId'}
                        or index['schema'] != INDEX_SCHEMA or index['identitySchema'] != IDENTITY_SCHEMA
                        or index['identityKeyId'] != self._key_id or index['storeBinding'] != self.binding
                        or index['kind'] != query['kind'] or index['hash'] != query['hash']
                        or any(not isinstance(index[k], str) or HEX.fullmatch(index[k]) is None for k in ['userIdHash', 'receiptId'])
                        or index['kind'] == 'userId' and index['userIdHash'] != index['hash']):
                    _fail('ebay_deletion_firestore_index_invalid')
                matches.append({k: index[k] for k in ['kind', 'hash', 'userIdHash', 'receiptId']})
            receipt_paths = sorted({RECEIPT_ROOT + match['receiptId'] for match in matches})
            receipts = self._documents(receipt_paths, transaction, read_end)
            for match in matches:
                row = receipts[RECEIPT_ROOT + match['receiptId']]
                receipt = row['value'] if row is not None else None
                if (type(receipt) is not dict or set(receipt) != {'schema', 'identitySchema', 'identityKeyId', 'storeBinding', 'id', 'identityHashes', 'eventDate', 'receivedAt', 'sequence'}
                        or receipt['schema'] != RECEIPT_SCHEMA or receipt['identitySchema'] != IDENTITY_SCHEMA
                        or receipt['identityKeyId'] != self._key_id or receipt['storeBinding'] != self.binding or receipt['id'] != match['receiptId']
                        or type(receipt['sequence']) is not int or not 1 <= receipt['sequence'] <= control['epoch']
                        or not _timestamp(receipt['eventDate']) or type(receipt['receivedAt']) is not int or not 0 <= receipt['receivedAt'] <= MAX_TIME):
                    _fail('ebay_deletion_firestore_receipt_invalid')
                identities = receipt['identityHashes']
                if (type(identities) is not dict or not {'userId'} <= set(identities) <= KINDS
                        or any(not isinstance(v, str) or HEX.fullmatch(v) is None for v in identities.values())
                        or identities['userId'] != match['userIdHash'] or identities.get(match['kind']) != match['hash']):
                    _fail('ebay_deletion_firestore_membership_invalid')
            return {'control': head, 'proof': {'identityKeyId': self._key_id, 'storeBinding': self.binding,
                    'controlUpdateTime': head['updateTime'], 'epoch': control['epoch'], 'restoreEpoch': control['restoreEpoch'], 'mode': control['mode']},
                'matches': matches, 'deleted': [{k: match[k] for k in ['kind', 'hash']} for match in matches],
                'hasHistory': control['epoch'] > 0}
        except Exception as error:
            if isinstance(error, DeletionGuardError):
                raise
            _fail('ebay_deletion_firestore_unavailable')
        finally:
            if transaction is not None:
                try:
                    self._rpc('rollback', {'transaction': transaction}, deadline)
                except Exception:
                    _fail('ebay_deletion_firestore_rollback_failed')


@dataclass(frozen=True, slots=True, eq=False, repr=False)
class IndexedSnapshot(_WeakSnapshot):
    gate_generation: str | None
    _bindings: frozenset
    _queried: frozenset
    _deleted: frozenset
    _owner: object
    _observed: float
    _expires: float

    def __repr__(self):
        return '<private indexed eBay deletion admission snapshot>'


class IndexedDeletionGuard(SharedDeletionGuard):
    requires_immutable_user_id = True

    def __init__(self, reader, key, *, gate_reader=None, clock=time.monotonic, io_seconds=5,
                 max_bindings=4096, expected_restore_epoch=None):
        if (not callable(getattr(reader, 'lookup', None)) or not callable(clock)
                or not _number(io_seconds) or not 0 < io_seconds <= 5
                or type(max_bindings) is not int or not 1 <= max_bindings <= 4096
                or gate_reader is not None and not callable(getattr(gate_reader, 'read', None))
                or expected_restore_epoch is not None and (
                    gate_reader is None or type(expected_restore_epoch) is not int
                    or not 0 <= expected_restore_epoch <= 9007199254740991)):
            _fail('ebay_deletion_guard_configuration')
        self.reader, self.backend, self.clock, self.io_seconds = reader, gate_reader, clock, io_seconds
        self._key, self._owner = _key(key), object()
        self._key_id, self._store_binding = identity_key_id(self._key), firestore_binding()
        self._bindings, self._registry_lock = weakref.WeakSet(), threading.RLock()
        self._views, self._view_lock = weakref.WeakSet(), threading.RLock()
        self.max_bindings = max_bindings
        self.expected_restore_epoch = expected_restore_epoch

    def bind_browse(self, username, exact_capture, *, user_id=None):
        with self._registry_lock:
            if len(self._bindings) >= self.max_bindings:
                _fail('ebay_deletion_binding_capacity')
            binding = super().bind_browse(username, exact_capture, user_id=user_id)
            self._bindings.add(binding)
            return binding

    def snapshot(self, deadline=None):
        start = self.clock()
        if not _number(start) or deadline is not None and not _number(deadline):
            _fail('ebay_deletion_guard_timeout')
        end = min(start + self.io_seconds, deadline if deadline is not None else float('inf'))
        if end <= start:
            _fail('ebay_deletion_guard_timeout')
        with self._registry_lock:
            bindings = frozenset(self._bindings)
        if len(bindings) > self.max_bindings:
            _fail('ebay_deletion_binding_capacity')
        candidates = frozenset(binding._user_id for binding in bindings if binding._user_id is not None)
        gate = self._gate(end) if self.backend is not None else None
        try:
            result = self.reader.lookup([{'kind': 'userId', 'hash': identity} for identity in sorted(candidates)], end)
        except DeletionGuardError:
            raise
        except Exception:
            _fail('ebay_deletion_firestore_unavailable')
        if (type(result) is not dict or set(result) != {'control', 'proof', 'matches', 'deleted', 'hasHistory'}
                or type(result['control']) is not dict or set(result['control']) != {'value', 'updateTime'}
                or not _timestamp(result['control']['updateTime'])):
            _fail('ebay_deletion_firestore_lookup_invalid')
        control = _control(result['control']['value'], self._key_id, self._store_binding)
        if self.expected_restore_epoch is not None and control['restoreEpoch'] != self.expected_restore_epoch:
            _fail('ebay_deletion_restore_blocked')
        proof = {'identityKeyId': self._key_id, 'storeBinding': self._store_binding,
                 'controlUpdateTime': result['control']['updateTime'], 'epoch': control['epoch'], 'restoreEpoch': control['restoreEpoch'], 'mode': control['mode']}
        if (result['proof'] != proof or type(result['hasHistory']) is not bool or result['hasHistory'] != (control['epoch'] > 0)
                or type(result['matches']) is not list or type(result['deleted']) is not list):
            _fail('ebay_deletion_firestore_lookup_invalid')
        deleted = set()
        for match in result['matches']:
            if (type(match) is not dict or set(match) != {'kind', 'hash', 'userIdHash', 'receiptId'}
                    or match['kind'] != 'userId' or not isinstance(match['hash'], str) or match['hash'] not in candidates
                    or match['userIdHash'] != match['hash'] or match['hash'] in deleted
                    or not isinstance(match['receiptId'], str) or HEX.fullmatch(match['receiptId']) is None):
                _fail('ebay_deletion_firestore_lookup_invalid')
            deleted.add(match['hash'])
        if (len(result['deleted']) != len(deleted) or any(type(row) is not dict or set(row) != {'kind', 'hash'}
                or row['kind'] != 'userId' or not isinstance(row['hash'], str) or row['hash'] not in deleted for row in result['deleted'])
                or len({row['hash'] for row in result['deleted']}) != len(deleted)):
            _fail('ebay_deletion_firestore_lookup_invalid')
        if self.backend is not None and self._gate(end) != gate:
            _fail('ebay_deletion_authority_changed')
        observed = self.clock()
        if not _number(observed) or not start <= observed < end:
            _fail('ebay_deletion_guard_timeout')
        view = IndexedSnapshot(gate, bindings, candidates, frozenset(deleted), self._owner, observed, end)
        with self._view_lock:
            self._views.add(view)
        return view

    def check(self, view, binding):
        if (type(view) is not IndexedSnapshot or type(binding) is not Binding or view._owner is not self._owner
                or binding._owner is not self._owner):
            return 'unknown'
        try:
            with self._view_lock:
                if view not in self._views:
                    return 'unknown'
            fields = [binding.capture_sha256, binding.source, binding.native_id, binding.url,
                      binding.observed_at, binding._identity, binding._user_id]
            instant = self.clock()
            if (not _number(instant) or not view._observed <= instant < view._expires or binding not in view._bindings
                    or binding._user_id is None or binding._user_id not in view._queried
                    or not hmac.compare_digest(binding._proof, self._binding_proof(fields))):
                return 'unknown'
            return 'deleted' if binding._user_id in view._deleted else 'allowed'
        except Exception:
            return 'unknown'
