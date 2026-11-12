"""Server-private, read-only shared deletion admission for eBay evidence.

No I/O occurs on import/configuration/binding. No secret files or user OAuth
tokens are read. Fresh snapshots use the independent queue's gate and receiver
notification fence and, in configured runtime use, a separate authority head.
They are admission observations, not deletion certificates, cross-replica drain
proofs, or protection against rollback of both authority and queue together.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
import hashlib
import hmac
import http.client
import json
import math
import re
import threading
import time
import weakref
from urllib.parse import quote, urlencode

GATE = 'ebay-deletion/v1/control/restore-gate.json'
FENCE = 'ebay-deletion/v1/control/notification-fence.json'
ROOT = 'ebay-deletion/v1/tombstones/'
AUTHORITY_HEAD = 'ebay-deletion-authority/v1/control/head.json'
AUTHORITY_SCHEMA = 'pot.ebay-deletion-authority-head.v1'
AUTHORITY_RECEIPTS = 'ebay-deletion-authority/v1/receipts/'
AUTHORITY_RECEIPT_SCHEMA = 'pot.ebay-deletion-authority-receipt.v1'
IDENTITY_SCHEMA = 'pot.ebay-account-identities.v2'
HEX = re.compile(r'[a-f0-9]{64}\Z')
GENERATION = re.compile(r'[1-9][0-9]{0,31}\Z')
STONE = re.compile(re.escape(ROOT) + r'[A-Za-z0-9_-]{1,200}\.json\Z')
FIRESTORE_DATABASE = 'projects/pivota-prod/databases/pot-ebay-deletion'
FIRESTORE_DOCUMENTS = '/v1/' + FIRESTORE_DATABASE + '/documents'


class DeletionGuardError(ValueError):
    """Fixed codes only; never includes a key, provider body or account name."""


def _fail(code='ebay_deletion_guard_unavailable'):
    raise DeletionGuardError(code) from None


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def _key(value):
    if isinstance(value, str):
        value = value.encode('utf-8')
    if not isinstance(value, bytes) or not 32 <= len(value) <= 4096:
        _fail('ebay_deletion_guard_configuration')
    return bytes(value)


def _mac(key, value):
    return hmac.new(key, value.encode('utf-8'), hashlib.sha256).hexdigest()


def identity_key_id(key):
    return _mac(_key(key), 'pot.ebay-account-key-binding.v1')


def backend_binding(bucket):
    """Match the fixed GCS handle identity issued by the actual Node factory."""
    if not isinstance(bucket, str) or re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', bucket) is None:
        _fail('ebay_deletion_guard_configuration')
    scope = {'schema': 'pot.object-backend-identity.v1', 'provider': 'gcs',
             'bucket': bucket, 'endpoint': 'https://storage.googleapis.com'}
    return hashlib.sha256(json.dumps(scope, separators=(',', ':')).encode('ascii')).hexdigest()


def authority_leaf_digest(notification_id, stone):
    """Canonical ASCII leaf shared with Node; no raw account identifiers."""
    if (not isinstance(notification_id, str) or HEX.fullmatch(notification_id) is None
            or type(stone) is not dict or set(stone) != {'identitySchema', 'identityKeyId', 'identities'}
            or stone.get('identitySchema') != IDENTITY_SCHEMA or not isinstance(stone.get('identityKeyId'), str)
            or HEX.fullmatch(stone['identityKeyId']) is None or type(stone.get('identities')) is not list
            or not 1 <= len(stone['identities']) <= 3
            or any(not isinstance(v, str) or HEX.fullmatch(v) is None for v in stone['identities'])
            or len(set(stone['identities'])) != len(stone['identities'])
            or stone['identities'] != sorted(stone['identities'])):
        _fail('ebay_deletion_authority_invalid')
    value = ['pot.ebay-authority-leaf.v1', notification_id, stone['identitySchema'],
             stone['identityKeyId'], sorted(stone['identities'])]
    return hashlib.sha256(json.dumps(value, separators=(',', ':')).encode('ascii')).hexdigest()


def identity_hash(value, key, kind='username'):
    if (kind not in {'userId', 'username', 'eiasToken'} or not isinstance(value, str)
            or not 1 <= len(value) <= 2048 or any(ord(c) < 32 or ord(c) == 127 for c in value)):
        _fail('ebay_deletion_binding_invalid')
    return _mac(_key(key), 'ebay-account-v2\0' + kind + '\0' + value)


def capture_sha256(value):
    try:
        raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')
        if len(raw) > 2 * 1024 * 1024:
            _fail('ebay_deletion_binding_invalid')
        return hashlib.sha256(raw).hexdigest()
    except (TypeError, ValueError, RecursionError, UnicodeError):
        _fail('ebay_deletion_binding_invalid')


def _strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                _fail()
            result[key] = value
        return result
    def invalid(_value):
        _fail()
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=pairs, parse_constant=invalid)
    except (ValueError, UnicodeError, RecursionError):
        _fail()


def _blocking_transport(url, *, headers, timeout, cancelled, connection_slot, method='GET', body=None):
    """Fixed hosts; Firestore POSTs are limited to read-only transaction RPCs."""
    from urllib.parse import urlsplit
    parsed = urlsplit(url)
    metadata = parsed.scheme == 'http' and parsed.netloc == 'metadata.google.internal'
    storage = parsed.scheme == 'https' and parsed.netloc == 'storage.googleapis.com'
    firestore = (parsed.scheme == 'https' and parsed.netloc == 'firestore.googleapis.com' and not parsed.query
                 and parsed.path in {FIRESTORE_DOCUMENTS + ':' + rpc for rpc in ('beginTransaction', 'batchGet', 'rollback')})
    if (not (metadata or storage or firestore) or parsed.fragment or parsed.username or parsed.password
            or firestore and (method != 'POST' or not isinstance(body, bytes) or len(body) > 65536)
            or not firestore and (method != 'GET' or body is not None)):
        _fail()
    connection = (http.client.HTTPConnection if metadata else http.client.HTTPSConnection)(parsed.hostname, timeout=timeout)
    # We connect explicitly below. A caller timeout may close this connection
    # between a cancellation check and http.client's native send path. Never
    # let request()/send() silently reconnect after that close.
    connection.auto_open = False
    connection_slot.append(connection)
    response = None
    try:
        end = time.monotonic() + timeout

        def require_active():
            if cancelled.is_set() or time.monotonic() >= end:
                _fail('ebay_deletion_guard_timeout')

        # Check at the last native dispatch boundary as well as before request
        # assembly. Closing a socket cannot recall I/O that already started,
        # but it must not authorize a new connection or a later header send.
        native_send = getattr(connection, 'send', None)
        if callable(native_send):
            def send_if_active(data):
                require_active()
                return native_send(data)
            connection.send = send_if_active

        require_active()
        connection.connect()
        require_active()
        # getresponse() detaches connection.sock for Connection: close or
        # HTTP/1.0 responses. The response's open makefile still owns this
        # socket until its body is closed, so retain it for bounded body reads.
        response_socket = connection.sock
        response_socket.settimeout(max(0.001, end - time.monotonic()))
        require_active()
        options = {'headers': headers}
        if body is not None:
            options['body'] = body
        connection.request(method, parsed.path + ('?' + parsed.query if parsed.query else ''), **options)
        response = connection.getresponse()
        require_active()
        if metadata and response.getheader('Metadata-Flavor') != 'Google':
            _fail()
        if response.status == 404:
            return 404, None
        if response.status != 200:
            _fail()
        chunks, size = [], 0
        while not response.isclosed():
            remaining = end - time.monotonic()
            if remaining <= 0 or cancelled.is_set():
                _fail('ebay_deletion_guard_timeout')
            response_socket.settimeout(remaining)
            part = response.read1(min(65536, 262145 - size))
            require_active()
            if not part:
                break
            size += len(part)
            if size > 262144:
                _fail()
            chunks.append(part)
        require_active()
        return 200, _strict_json(b''.join(chunks))
    except DeletionGuardError:
        raise
    except Exception:
        _fail()
    finally:
        try:
            if response is not None:
                response.close()
        finally:
            connection.close()


# DNS resolution in the standard HTTP client is not socket-timeout bounded.
# Limit caller wait AND outstanding daemon operations. A timed-out resolver can
# remain alive, but it retains its slot and cannot later send an HTTP request;
# no new unbounded threads accrue and non-eBay code never uses this pool.
_TRANSPORT_SLOTS = threading.BoundedSemaphore(4)
_SCAN_SLOTS = threading.BoundedSemaphore(4)


class _Cancellation:
    def __init__(self, parent=None):
        self.local, self.parent = threading.Event(), parent

    def is_set(self):
        return self.local.is_set() or self.parent is not None and self.parent.is_set()

    def set(self):
        self.local.set()


def _transport(url, *, headers, timeout, cancelled=None, method='GET', body=None):
    if not _number(timeout) or not 0 < timeout <= 10:
        _fail('ebay_deletion_guard_timeout')
    if not _TRANSPORT_SLOTS.acquire(blocking=False):
        _fail('ebay_deletion_guard_busy')
    done, cancelled, result, error, connection_slot = threading.Event(), _Cancellation(cancelled), [], [], []
    def execute():
        try:
            result.append(_blocking_transport(url, headers=headers, timeout=timeout,
                cancelled=cancelled, connection_slot=connection_slot, method=method, body=body))
        except Exception as exc:
            error.append(exc if isinstance(exc, DeletionGuardError) else DeletionGuardError('ebay_deletion_guard_unavailable'))
        finally:
            _TRANSPORT_SLOTS.release()
            done.set()
    worker = threading.Thread(target=execute, name='ebay-deletion-read', daemon=True)
    try:
        worker.start()
    except Exception:
        _TRANSPORT_SLOTS.release()
        _fail()
    end = time.monotonic() + timeout
    while not done.wait(min(0.01, max(0, end - time.monotonic()))):
        if cancelled.is_set() or time.monotonic() >= end:
            cancelled.set()
            for connection in connection_slot:
                try: connection.close()
                except Exception: pass
            _fail('ebay_deletion_guard_timeout')
    if error:
        raise error[0]
    if not result:
        _fail()
    return result[0]


class _ReadCredentials:
    """Metadata-only credentials shared by the fixed read-only transports."""
    def __init__(self, *, io=_transport, clock=time.monotonic):
        self.io, self.clock = io, clock
        self._token = None
        self._token_until = 0
        self._lock = threading.Lock()
        self._scope = threading.local()

    def _remaining(self, deadline):
        cancelled = getattr(self._scope, 'cancelled', None)
        if cancelled is not None and cancelled.is_set():
            _fail('ebay_deletion_guard_timeout')
        remaining = deadline - self.clock()
        if not _number(remaining) or remaining <= 0:
            _fail('ebay_deletion_guard_timeout')
        return min(1.5, remaining)

    def _auth(self, deadline):
        if not self._lock.acquire(timeout=self._remaining(deadline)):
            _fail('ebay_deletion_guard_timeout')
        try:
            if self._token is None or self.clock() >= self._token_until:
                status, value = self.io('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
                    headers={'Metadata-Flavor': 'Google'}, timeout=self._remaining(deadline))
                if (status != 200 or type(value) is not dict or not isinstance(value.get('access_token'), str)
                        or re.fullmatch(r'[!-~]{1,8192}', value['access_token']) is None
                        or type(value.get('expires_in')) is not int or not 1 <= value['expires_in'] <= 86400):
                    _fail()
                self._token, self._token_until = value['access_token'], self.clock() + max(0, value['expires_in'] - 60)
            return self._token
        finally:
            self._lock.release()


class QueueReader(_ReadCredentials):
    """Generation-pinned GCS reads of only the deletion authority namespace."""
    def __init__(self, bucket, *, authority_bucket=None, io=_transport, clock=time.monotonic):
        if not isinstance(bucket, str) or re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', bucket) is None:
            _fail('ebay_deletion_guard_configuration')
        if authority_bucket is not None:
            backend_binding(authority_bucket)
            if authority_bucket == bucket:
                _fail('ebay_deletion_guard_configuration')
        self.bucket, self.authority_bucket = bucket, authority_bucket
        super().__init__(io=io, clock=clock)

    def _call(self, path, deadline):
        token = self._auth(deadline)
        options = {'headers': {'Authorization': 'Bearer ' + token}, 'timeout': self._remaining(deadline)}
        if self.io is _transport:
            options['cancelled'] = getattr(self._scope, 'cancelled', None)
        status, value = self.io('https://storage.googleapis.com' + path, **options)
        self._remaining(deadline)
        return status, value

    def read(self, name, deadline):
        if name not in {GATE, FENCE} and not STONE.fullmatch(name):
            _fail('ebay_deletion_guard_scope')
        return self._read_bucket_object(self.bucket, name, deadline)

    def read_authority_head(self, deadline):
        if self.authority_bucket is None:
            _fail('ebay_deletion_guard_configuration')
        return self._read_bucket_object(self.authority_bucket, AUTHORITY_HEAD, deadline)

    def read_authority_receipt(self, notification_id, deadline):
        if self.authority_bucket is None:
            _fail('ebay_deletion_guard_configuration')
        if not isinstance(notification_id, str) or HEX.fullmatch(notification_id) is None:
            _fail('ebay_deletion_guard_scope')
        return self._read_bucket_object(self.authority_bucket, AUTHORITY_RECEIPTS + notification_id + '.json', deadline)

    def _read_bucket_object(self, bucket, name, deadline):
        path = '/storage/v1/b/' + bucket + '/o/' + quote(name, safe='')
        status, meta = self._call(path + '?fields=generation,size', deadline)
        if status == 404:
            return None
        if (status != 200 or type(meta) is not dict or not isinstance(meta.get('generation'), str)
                or GENERATION.fullmatch(meta['generation']) is None or not isinstance(meta.get('size'), str)
                or re.fullmatch(r'[0-9]{1,16}', meta['size']) is None or int(meta['size']) > 16384):
            _fail()
        status, value = self._call(path + '?alt=media&generation=' + meta['generation'], deadline)
        if status != 200 or type(value) is not dict:
            _fail()
        return {'generation': meta['generation'], 'value': value}

    def list_page(self, prefix, cursor, deadline):
        if prefix != ROOT or (cursor is not None and (not isinstance(cursor, str) or not 1 <= len(cursor) <= 8192
                or any(ord(c) < 32 or ord(c) == 127 for c in cursor))):
            _fail('ebay_deletion_guard_scope')
        query = {'prefix': ROOT, 'maxResults': '200', 'fields': 'items(name),nextPageToken'}
        if cursor is not None:
            query['pageToken'] = cursor
        status, value = self._call('/storage/v1/b/' + self.bucket + '/o?' + urlencode(query), deadline)
        if status != 200 or type(value) is not dict or set(value) - {'items', 'nextPageToken'}:
            _fail()
        items = value.get('items', [])
        if type(items) is not list or len(items) > 200 or any(type(v) is not dict or set(v) != {'name'} for v in items):
            _fail()
        return {'names': [v['name'] for v in items], 'cursor': value.get('nextPageToken')}


class _WeakBinding:
    __slots__ = ('__weakref__',)


@dataclass(frozen=True, slots=True, eq=False, repr=False)
class Binding(_WeakBinding):
    capture_sha256: str
    source: str
    native_id: str
    url: str
    observed_at: str
    _identity: str = field(repr=False)
    _user_id: str | None = field(repr=False)
    _owner: object = field(repr=False)
    _proof: str = field(repr=False)

    def __repr__(self):
        return '<private eBay deletion binding>'


class _WeakSnapshot:
    __slots__ = ('__weakref__',)


@dataclass(frozen=True, slots=True, eq=False, repr=False)
class Snapshot(_WeakSnapshot):
    gate_generation: str
    fence_generation: str
    authority_generation: str | None
    _identities: frozenset
    _owner: object
    _expires: float
    _observed: float
    _proof: str

    def __repr__(self):
        return '<private eBay deletion admission snapshot>'


class SharedDeletionGuard:
    def __init__(self, backend, key, *, clock=time.monotonic, io_seconds=5, max_pages=5, max_records=1000,
                 require_authority=False):
        if (not callable(getattr(backend, 'read', None)) or not callable(getattr(backend, 'list_page', None))
                or not callable(clock) or not _number(io_seconds) or not 0 < io_seconds <= 10
                or type(max_pages) is not int or not 1 <= max_pages <= 10
                or type(max_records) is not int or not 1 <= max_records <= 2000 or type(require_authority) is not bool):
            _fail('ebay_deletion_guard_configuration')
        self.backend, self._key, self.clock = backend, _key(key), clock
        self._key_id, self._owner = identity_key_id(self._key), object()
        # Bare injected backends are retained for isolated legacy-unit seams.
        # configure(enabled=True), the real service path, always requires this.
        self._authority_reader = None
        authority_bucket = getattr(backend, 'authority_bucket', None)
        if require_authority or authority_bucket is not None or isinstance(backend, QueueReader):
            queue_bucket = getattr(backend, 'bucket', None)
            if (not callable(getattr(backend, 'read_authority_head', None))
                    or not callable(getattr(backend, 'read_authority_receipt', None))
                    or authority_bucket is None or queue_bucket == authority_bucket):
                _fail('ebay_deletion_guard_configuration')
            self._queue_binding, self._authority_binding = backend_binding(queue_bucket), backend_binding(authority_bucket)
            self._authority_reader = backend.read_authority_head
            self._authority_receipt_reader = backend.read_authority_receipt
        # Issued immutable observations are weakly held for their operation.
        # Rechecking an entire thousand-record view for every cached offer
        # would amplify CPU/lock time and could stall unrelated platforms.
        self._views, self._view_lock = weakref.WeakSet(), threading.RLock()
        self.io_seconds, self.max_pages, self.max_records = io_seconds, max_pages, max_records

    def _binding_proof(self, fields):
        return _mac(self._key, 'pot.ebay-private-binding.v1\0' + json.dumps(fields, ensure_ascii=False, separators=(',', ':')))

    def _view_proof(self, gate, fence, authority, identities, observed, expires):
        return _mac(self._key, 'pot.ebay-private-view.v1\0' + json.dumps([gate, fence, authority, sorted(identities), observed, expires], separators=(',', ':')))

    def bind_browse(self, username, exact_capture, *, user_id=None):
        identity = identity_hash(username, self._key)
        immutable = identity_hash(user_id, self._key, 'userId') if user_id is not None else None
        if (type(exact_capture) is not dict or exact_capture.get('source') != 'ebay_us'
                or exact_capture.get('seller_native_id') != username
                or not isinstance(exact_capture.get('native_id'), str)
                or re.fullmatch(r'v1\|[0-9]{8,20}\|0', exact_capture['native_id']) is None
                or exact_capture.get('url') != 'https://www.ebay.com/itm/' + exact_capture['native_id'].split('|')[1]
                or not isinstance(exact_capture.get('observed_at'), str) or not 1 <= len(exact_capture['observed_at']) <= 64):
            _fail('ebay_deletion_binding_invalid')
        seller = exact_capture.get('seller')
        if (user_id is not None and isinstance(seller, dict) and seller.get('userId') is not None
                and seller['userId'] != user_id):
            _fail('ebay_deletion_binding_invalid')
        fields = [capture_sha256(exact_capture), 'ebay_us', exact_capture['native_id'], exact_capture['url'], exact_capture['observed_at'], identity, immutable]
        return Binding(*fields, self._owner, self._binding_proof(fields))

    def _row(self, name, deadline):
        if self.clock() >= deadline:
            _fail('ebay_deletion_guard_timeout')
        row = self.backend.read(name, deadline)
        if (type(row) is not dict or set(row) != {'generation', 'value'} or not isinstance(row['generation'], str)
                or GENERATION.fullmatch(row['generation']) is None or type(row['value']) is not dict):
            _fail()
        return row

    def _gate(self, deadline):
        row = self._row(GATE, deadline)
        if (set(row['value']) != {'schema', 'identityKeyId', 'mode'} or row['value']['schema'] != 'pot.ebay-restore-gate.v2'
                or row['value']['identityKeyId'] != self._key_id or row['value']['mode'] != 'open'):
            _fail('ebay_deletion_restore_blocked')
        return row['generation']

    def _fence(self, deadline):
        row = self._row(FENCE, deadline)
        value = row['value']
        if (set(value) != {'schema', 'identityKeyId', 'state', 'pending', 'owner', 'leaseUntil'}
                or value['schema'] != 'pot.ebay-notification-fence.v1' or value['identityKeyId'] != self._key_id
                or value['state'] != 'stable' or value['pending'] is not None or value['owner'] is not None
                or type(value['leaseUntil']) is not int or value['leaseUntil'] != 0):
            _fail('ebay_deletion_notification_fence_unavailable')
        return row['generation']

    def _authority_head(self, deadline):
        if self.clock() >= deadline:
            _fail('ebay_deletion_guard_timeout')
        row = self._authority_reader(deadline)
        if (type(row) is not dict or set(row) != {'generation', 'value'}
                or not isinstance(row['generation'], str) or GENERATION.fullmatch(row['generation']) is None
                or type(row['value']) is not dict):
            _fail('ebay_deletion_authority_unavailable')
        value = row['value']
        if (set(value) != {'schema', 'identityKeyId', 'queueBinding', 'authorityBinding', 'count', 'digest',
                          'state', 'pending', 'owner', 'leaseUntil'}
                or value['schema'] != AUTHORITY_SCHEMA or value['identityKeyId'] != self._key_id
                or value['queueBinding'] != self._queue_binding or value['authorityBinding'] != self._authority_binding
                or value['state'] != 'stable' or value['pending'] is not None or value['owner'] is not None
                or type(value['leaseUntil']) is not int or value['leaseUntil'] != 0
                or type(value['count']) is not int or not 0 <= value['count'] <= 1000000
                or not isinstance(value['digest'], str) or HEX.fullmatch(value['digest']) is None
                or value['count'] == 0 and value['digest'] != '0' * 64):
            _fail('ebay_deletion_authority_invalid')
        return row

    def _authority_membership(self, notification_id, stone, deadline):
        # Count/XOR is only a scan diagnostic, not authenticated membership.
        # Every queue leaf must agree with an independently preserved receipt.
        if self.clock() >= deadline:
            _fail('ebay_deletion_guard_timeout')
        row = self._authority_receipt_reader(notification_id, deadline)
        if (type(row) is not dict or set(row) != {'generation', 'value'}
                or not isinstance(row['generation'], str) or GENERATION.fullmatch(row['generation']) is None
                or type(row['value']) is not dict or set(row['value']) != {'schema', 'receipt'}
                or row['value']['schema'] != AUTHORITY_RECEIPT_SCHEMA):
            _fail('ebay_deletion_authority_receipt_unavailable')
        receipt = row['value']['receipt']
        if (type(receipt) is not dict or set(receipt) != {'id', 'identitySchema', 'identityKeyId', 'identities', 'eventDate', 'receivedAt'}
                or receipt['id'] != notification_id or receipt['identitySchema'] != stone['identitySchema']
                or receipt['identityKeyId'] != stone['identityKeyId'] or receipt['identities'] != stone['identities']
                or type(receipt['receivedAt']) is not int or not 0 <= receipt['receivedAt'] <= 4102444800000
                or not isinstance(receipt['eventDate'], str)
                or re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})', receipt['eventDate']) is None):
            _fail('ebay_deletion_authority_receipt_invalid')
        try:
            datetime.fromisoformat(receipt['eventDate'].replace('Z', '+00:00'))
        except ValueError:
            _fail('ebay_deletion_authority_receipt_invalid')

    def _stone(self, name, deadline, authority, cancelled=None):
        def active():
            if self.clock() >= deadline or cancelled is not None and cancelled.is_set():
                _fail('ebay_deletion_guard_timeout')
        active()
        value = self._row(name, deadline)['value']
        active()
        ids = value.get('identities')
        if (set(value) != {'identitySchema', 'identityKeyId', 'identities'} or value['identitySchema'] != IDENTITY_SCHEMA
                or value['identityKeyId'] != self._key_id or type(ids) is not list or not 1 <= len(ids) <= 3
                or any(not isinstance(v, str) or HEX.fullmatch(v) is None for v in ids) or len(set(ids)) != len(ids)):
            _fail()
        digest = 0
        if authority:
            notification_id = name[len(ROOT):-5]
            digest = int(authority_leaf_digest(notification_id, value), 16)
            self._authority_membership(notification_id, value, deadline)
            active()
        return tuple(ids), digest

    def _authority_page(self, names, deadline):
        """Four bounded workers; no cache, unbounded executor, or orphan queue.

        Stuck injected backends retain a process-wide slot until they finish.
        Real QueueReader operations also propagate cancellation to transport,
        including the last native dispatch boundary after a delayed DNS lookup.
        """
        if not names:
            return []
        count = 0
        for _ in range(min(4, len(names))):
            if not _SCAN_SLOTS.acquire(blocking=False):
                break
            count += 1
        if count == 0:
            _fail('ebay_deletion_guard_busy')
        cancelled, lock, errors, events = threading.Event(), threading.Lock(), [], []
        results, position = [None] * len(names), 0
        wall_end = time.monotonic() + max(0, deadline - self.clock())

        def execute(done):
            nonlocal position
            reader = self.backend if isinstance(self.backend, QueueReader) else None
            if reader is not None:
                reader._scope.cancelled = cancelled
            try:
                while not cancelled.is_set():
                    with lock:
                        if cancelled.is_set() or position >= len(names):
                            return
                        index = position
                        position += 1
                    results[index] = self._stone(names[index], deadline, True, cancelled)
            except Exception as error:
                with lock:
                    if not errors:
                        errors.append(error if isinstance(error, DeletionGuardError) else DeletionGuardError('ebay_deletion_guard_unavailable'))
                    cancelled.set()
            finally:
                if reader is not None:
                    del reader._scope.cancelled
                _SCAN_SLOTS.release()
                done.set()

        started = 0
        try:
            for _ in range(count):
                if self.clock() >= deadline or time.monotonic() >= wall_end:
                    _fail('ebay_deletion_guard_timeout')
                done = threading.Event()
                worker = threading.Thread(target=execute, args=(done,), name='ebay-deletion-scan', daemon=True)
                worker.start()
                started += 1
                events.append(done)
            for done in events:
                while not done.wait(0.01):
                    if errors:
                        raise errors[0]
                    if self.clock() >= deadline or time.monotonic() >= wall_end:
                        _fail('ebay_deletion_guard_timeout')
            if errors:
                raise errors[0]
            if any(value is None for value in results):
                _fail()
            return results
        finally:
            cancelled.set()
            for _ in range(count - started):
                _SCAN_SLOTS.release()

    def snapshot(self, deadline=None):
        start = self.clock()
        if not _number(start) or (deadline is not None and not _number(deadline)):
            _fail('ebay_deletion_guard_timeout')
        end = min(start + self.io_seconds, deadline if deadline is not None else math.inf)
        if end <= start:
            _fail('ebay_deletion_guard_timeout')
        try:
            authority = self._authority_head(end) if self._authority_reader is not None else None
            gate, fence = self._gate(end), self._fence(end)
            cursor, cursors, seen, identities = None, set(), set(), set()
            aggregate = 0
            for _ in range(self.max_pages):
                if self.clock() >= end:
                    _fail('ebay_deletion_guard_timeout')
                page = self.backend.list_page(ROOT, cursor, end)
                if (type(page) is not dict or set(page) != {'names', 'cursor'} or type(page['names']) is not list
                        or len(page['names']) > 200 or any(not isinstance(n, str) or STONE.fullmatch(n) is None for n in page['names'])
                        or len(set(page['names'])) != len(page['names']) or seen.intersection(page['names'])):
                    _fail()
                seen.update(page['names'])
                if len(seen) > self.max_records:
                    _fail('ebay_deletion_guard_scan_bound')
                rows = self._authority_page(page['names'], end) if authority is not None else (
                    self._stone(name, end, False) for name in page['names'])
                for ids, digest in rows:
                    identities.update(ids)
                    aggregate ^= digest
                cursor = page['cursor']
                if cursor is None:
                    break
                if (not isinstance(cursor, str) or not 1 <= len(cursor) <= 8192 or cursor in cursors
                        or any(ord(c) < 32 or ord(c) == 127 for c in cursor)):
                    _fail()
                cursors.add(cursor)
            else:
                _fail('ebay_deletion_guard_scan_bound')
            if self._fence(end) != fence or self._gate(end) != gate:
                _fail('ebay_deletion_authority_changed')
            authority_generation = None
            if authority is not None:
                after = self._authority_head(end)
                if after != authority:
                    _fail('ebay_deletion_authority_changed')
                if authority['value']['count'] != len(seen) or authority['value']['digest'] != f'{aggregate:064x}':
                    _fail('ebay_deletion_authority_incomplete')
                authority_generation = authority['generation']
            observed = self.clock()
            if not _number(observed) or not start <= observed < end:
                _fail('ebay_deletion_guard_timeout')
            view = Snapshot(gate, fence, authority_generation, frozenset(identities), self._owner, end, observed,
                self._view_proof(gate, fence, authority_generation, identities, observed, end))
            with self._view_lock:
                self._views.add(view)
            return view
        except DeletionGuardError:
            raise
        except Exception:
            _fail()

    def check(self, view, binding):
        # An opaque v2 identity cannot prove that a different Browse username
        # belongs to another account. Legacy aliases/renames remain unresolved.
        if (type(view) is not Snapshot or type(binding) is not Binding or view._owner is not self._owner
                or binding._owner is not self._owner):
            return 'unknown'
        try:
            with self._view_lock:
                if view not in self._views:
                    return 'unknown'
            instant = self.clock()
            fields = [binding.capture_sha256, binding.source, binding.native_id, binding.url, binding.observed_at, binding._identity, binding._user_id]
            if (not _number(instant) or not view._observed <= instant < view._expires
                    or not hmac.compare_digest(binding._proof, self._binding_proof(fields))):
                return 'unknown'
        except Exception:
            return 'unknown'
        # A known immutable account ID takes precedence over a reused alias.
        # Legacy full-history observations still withhold an unmatched account.
        if binding._user_id is not None:
            if binding._user_id in view._identities:
                return 'deleted'
            return 'unknown' if view._identities else 'allowed'
        if binding._identity in view._identities:
            return 'deleted'
        return 'unknown' if view._identities else 'allowed'


def configure(env, *, enabled=False, reader_factory=QueueReader, firestore_reader_factory=None):
    if enabled is False:
        return None
    if enabled is not True or env.get('EBAY_DELETION_STATE_GUARD_ENABLED') != 'true':
        _fail('ebay_deletion_guard_configuration')
    try:
        key = _key(env.get('EBAY_DELETION_HASH_KEY'))
        expected_restore_epoch = None
        restore_epoch = env.get('EBAY_DELETION_BROWSE_RESTORE_EPOCH')
        if env.get('K_SERVICE') == 'pot-beta-app':
            if (env.get('GOOGLE_CLOUD_PROJECT') != 'pivota-prod'
                    or env.get('POKEMON_CREATOR_BETA_MODE') != 'true'
                    or env.get('POKEMON_COMMERCE_EBAY_BROWSE_ENABLED') != 'true'
                    or env.get('POKEMON_CREATOR_STATE_MAINTENANCE') != 'false'
                    or env.get('EBAY_DELETION_QUEUE_BUCKET') != 'pivota-prod-pot-ebay-deletion-388293626878'
                    or not isinstance(restore_epoch, str)
                    or re.fullmatch(r'0|[1-9][0-9]{0,15}', restore_epoch) is None):
                _fail('ebay_deletion_guard_configuration')
            expected_restore_epoch = int(restore_epoch)
        elif restore_epoch is not None:
            _fail('ebay_deletion_guard_configuration')
        if env.get('EBAY_DELETION_AUTHORITY_DRIVER') == 'firestore':
            from .ebay_firestore_guard import FirestoreReader, IndexedDeletionGuard
            database = env.get('EBAY_DELETION_FIRESTORE_DATABASE')
            if database != FIRESTORE_DATABASE:
                _fail('ebay_deletion_guard_configuration')
            bucket = env.get('EBAY_DELETION_QUEUE_BUCKET')
            backend_binding(bucket)
            gate = reader_factory(bucket)
            factory = firestore_reader_factory or FirestoreReader
            reader = factory(key, database)
            return IndexedDeletionGuard(reader, key, gate_reader=gate, expected_restore_epoch=expected_restore_epoch)
        # This seam is for explicit isolated legacy fixtures only. The actual
        # runtime's default factory can no longer select a lifetime GCS scan.
        if reader_factory is QueueReader or firestore_reader_factory is not None or expected_restore_epoch is not None:
            _fail('ebay_deletion_guard_configuration')
        bucket, authority_bucket = env.get('EBAY_DELETION_QUEUE_BUCKET'), env.get('EBAY_DELETION_AUTHORITY_BUCKET')
        backend_binding(bucket)
        backend_binding(authority_bucket)
        if authority_bucket in {bucket, env.get('POKEMON_CREATOR_STATE_BUCKET'),
                                env.get('EBAY_DELETION_STATE_BUCKET'), 'pivota-prod-pot-beta-state-388293626878'}:
            _fail('ebay_deletion_guard_configuration')
        backend = reader_factory(bucket, authority_bucket=authority_bucket)
        if getattr(backend, 'bucket', None) != bucket or getattr(backend, 'authority_bucket', None) != authority_bucket:
            _fail('ebay_deletion_guard_configuration')
        return SharedDeletionGuard(backend, key, require_authority=True)
    except Exception:
        _fail('ebay_deletion_guard_configuration')
