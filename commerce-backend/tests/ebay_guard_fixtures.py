"""Synthetic, in-memory authority with deterministic generation/race seams."""
import copy
import threading
from pokemon_index.ebay_deletion_guard import GATE, FENCE, ROOT, identity_key_id, identity_hash

KEY = 'synthetic-deletion-shared-guard-key-000000'


class Clock:
    def __init__(self): self.value = 100.0
    def __call__(self): return self.value


class Authority:
    def __init__(self):
        self.rows, self.calls, self.serial = {}, [], 0
        self.lock = threading.RLock()
        self.on_read, self.on_page = None, None
        self.put(GATE, {'schema': 'pot.ebay-restore-gate.v2', 'identityKeyId': identity_key_id(KEY), 'mode': 'open'})
        self.stable()

    def put(self, name, value):
        with self.lock:
            self.serial += 1
            self.rows[name] = {'generation': str(self.serial), 'value': copy.deepcopy(value)}

    def stable(self):
        self.put(FENCE, {'schema': 'pot.ebay-notification-fence.v1', 'identityKeyId': identity_key_id(KEY),
            'state': 'stable', 'pending': None, 'owner': None, 'leaseUntil': 0})

    def add(self, username, index=1, kind='username', *, commit=True):
        self.put(ROOT + f'{index:064x}.json', {'identitySchema': 'pot.ebay-account-identities.v2',
            'identityKeyId': identity_key_id(KEY), 'identities': [identity_hash(username, KEY, kind)]})
        if commit: self.stable()

    def read(self, name, deadline):
        self.calls.append(('read', name))
        if self.on_read: self.on_read(name)
        with self.lock: return copy.deepcopy(self.rows.get(name))

    def list_page(self, prefix, cursor, deadline):
        self.calls.append(('list', prefix, cursor))
        with self.lock:
            names = sorted(n for n in self.rows if n.startswith(prefix) and (cursor is None or n > cursor))
            page = {'names': names[:200], 'cursor': names[199] if len(names) > 200 else None}
        if self.on_page: self.on_page(prefix, cursor, page)
        return page


def capture(username='synthetic-seller'):
    return {'source': 'ebay_us', 'native_id': 'v1|123456789012|0', 'url': 'https://www.ebay.com/itm/123456789012',
        'observed_at': '2026-01-01T00:00:00+00:00', 'seller_native_id': username, 'title': 'Synthetic item',
        'evidence_ref': 'ebay-browse:sha256:' + 'a' * 64}
