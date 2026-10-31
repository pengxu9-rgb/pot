"""Mandatory immutable single-member gzip storage for the private image route.

Fresh materialization remains inside the original startup deadline. Its output
receives all existing full raw-database, artifact, native and request guards.
No preexisting output, alternate raw catalog or native bootstrap is selected.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import time
import uuid
import zlib

from . import collector_runtime as runtime

_PACKAGED_ARCHIVE = Path('/app/catalog.sqlite3.gz')
_PACKAGED_MANIFEST = Path('/app/catalog-storage-manifest.json')
_PACKAGED_OUTPUT_PARENT = Path('/tmp')

FORMAT = 'pokemon.exact-catalog-storage.gzip.v1'
MAX_MANIFEST_BYTES = 65536
MAX_DATABASE_BYTES = 1024 * 1024 * 1024
MAX_COMPRESSED_BYTES = 1024 * 1024 * 1024
INPUT_CHUNK_BYTES = 1024 * 1024
OUTPUT_CHUNK_BYTES = 1024 * 1024
HEX = re.compile(r'[0-9a-f]{64}\Z')


class StorageInvalid(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise StorageInvalid(message)


def checkpoint(expires):
    runtime.checkpoint()
    if time.monotonic() >= expires:
        raise runtime.CatalogDeadline()


def _identity(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def file_identity(path):
    info = Path(path).lstat()
    require(stat.S_ISREG(info.st_mode), 'ordinary input file required')
    return _identity(info)


def open_input(path, limit):
    path = Path(path)
    before = file_identity(path)
    require(before[2] <= limit, 'input byte bound')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        require(_identity(os.fstat(fd)) == before, 'input replaced before open')
    except BaseException:
        os.close(fd)
        raise
    return fd, before


def check_input(path, fd, before):
    require(_identity(os.fstat(fd)) == before and file_identity(path) == before,
            'input changed while reading')


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate storage manifest field')
        result[key] = value
    return result


def read_manifest(path, expected_sha256, expires):
    checkpoint(expires)
    require(type(expected_sha256) is str and HEX.fullmatch(expected_sha256),
            'trusted manifest digest required')
    fd, before = open_input(path, MAX_MANIFEST_BYTES)
    try:
        raw = os.read(fd, MAX_MANIFEST_BYTES + 1)
        require(len(raw) == before[2] and not os.read(fd, 1), 'manifest length drift')
        check_input(path, fd, before)
    finally:
        os.close(fd)
    require(hashlib.sha256(raw).hexdigest() == expected_sha256, 'storage manifest pin mismatch')
    try:
        value = json.loads(raw, object_pairs_hook=_pairs,
                           parse_constant=lambda _x: (_ for _ in ()).throw(StorageInvalid('nonfinite manifest')))
    except (UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise StorageInvalid('invalid storage manifest') from exc
    require(type(value) is dict and set(value) == {'schema', 'compression', 'gzip_sha256', 'gzip_bytes',
                                                 'database_sha256', 'database_bytes'}, 'storage manifest fields')
    require(value['schema'] == FORMAT and value['compression'] == 'gzip-single-member', 'storage format')
    for key in ('gzip_sha256', 'database_sha256'):
        require(type(value[key]) is str and HEX.fullmatch(value[key]), 'storage digest field')
    for key, limit in (('gzip_bytes', MAX_COMPRESSED_BYTES), ('database_bytes', MAX_DATABASE_BYTES)):
        require(type(value[key]) is int and 0 < value[key] <= limit, 'storage size field')
    checkpoint(expires)
    return value, before


def _write_all(fd, raw, expires):
    view = memoryview(raw)
    while view:
        checkpoint(expires)
        count = os.write(fd, view)
        require(count > 0, 'short materialization write')
        view = view[count:]


class MaterializedCatalog:
    """Own one private materialized directory and its immutable input guards."""
    def __init__(self, path, parent_fd, directory_fd, directory_name, archive_path,
                 archive_identity, manifest_path, manifest_identity):
        self.path=path
        self._parent_fd=parent_fd;self._directory_fd=directory_fd
        self._directory_name=directory_name;self._closed=False
        self._directory_identity=_identity(os.fstat(directory_fd))[:2]
        self._input_identities=((Path(archive_path),archive_identity),(Path(manifest_path),manifest_identity))

    def check(self):
        try:
            current=self.path.parent.lstat()
            require(not self._closed and stat.S_ISDIR(current.st_mode) and
                    (current.st_dev,current.st_ino)==self._directory_identity,
                    'materialization directory changed')
            for path,identity in self._input_identities:
                require(file_identity(path)==identity,'compressed catalog input changed')
        except (OSError,StorageInvalid) as exc:
            raise runtime.CatalogSnapshotChanged() from exc

    def close(self):
        if self._closed:return
        self._closed=True
        try:
            # Relative descriptor operations never traverse an output symlink.
            os.unlink('catalog.sqlite3',dir_fd=self._directory_fd)
            current=os.stat(self._directory_name,dir_fd=self._parent_fd,follow_symlinks=False)
            require(stat.S_ISDIR(current.st_mode) and (current.st_dev,current.st_ino)==self._directory_identity,
                    'owned materialization directory replaced before cleanup')
            os.rmdir(self._directory_name,dir_fd=self._parent_fd)
        finally:
            os.close(self._directory_fd);os.close(self._parent_fd)


def materialize(archive_path, manifest_path, *, expected_manifest_sha256, output_parent, expires):
    """Always produce one fresh private inode; failure deletes all partial data.

    `expires` is the existing finite startup expiry, never a fresh budget after
    decompression. This does not publish a server or weaken later raw checks.
    """
    started = time.monotonic()
    require(type(expires) in (int, float) and math.isfinite(expires) and 0 < expires - started <= 8.0,
            'bounded original startup expiry required')
    checkpoint(expires)
    spec, manifest_identity = read_manifest(manifest_path, expected_manifest_sha256, expires)
    archive_fd, archive_identity = open_input(archive_path, MAX_COMPRESSED_BYTES)
    parent_fd = directory_fd = output_fd = None
    directory_name = None; directory_created = False;directory_identity=None
    try:
        require(archive_identity[2] == spec['gzip_bytes'], 'compressed byte count mismatch')
        parent = Path(output_parent)
        parent_info = parent.lstat()
        require(stat.S_ISDIR(parent_info.st_mode), 'ordinary output parent required')
        parent_fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        require((os.fstat(parent_fd).st_dev, os.fstat(parent_fd).st_ino) ==
                (parent_info.st_dev, parent_info.st_ino), 'output parent replaced before open')
        directory_name = 'pokemon-catalog-' + uuid.uuid4().hex
        os.mkdir(directory_name, mode=0o700, dir_fd=parent_fd)
        directory_created = True
        created_directory=os.stat(directory_name,dir_fd=parent_fd,follow_symlinks=False)
        require(stat.S_ISDIR(created_directory.st_mode),'created output directory replaced')
        directory_identity=(created_directory.st_dev,created_directory.st_ino)
        directory_fd = os.open(directory_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
        opened_directory=os.fstat(directory_fd)
        require((opened_directory.st_dev,opened_directory.st_ino)==directory_identity and
                stat.S_IMODE(opened_directory.st_mode) == 0o700, 'private output directory identity or mode')
        output_fd = os.open('partial.sqlite3', os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                            mode=0o600, dir_fd=directory_fd)
        original_output = os.fstat(output_fd)
        compressed_hash = hashlib.sha256(); raw_hash = hashlib.sha256()
        compressed_bytes = raw_bytes = 0
        decoder = zlib.decompressobj(wbits=31)
        while True:
            checkpoint(expires)
            part = os.read(archive_fd, INPUT_CHUNK_BYTES)
            if not part:
                break
            require(not decoder.eof, 'trailing compressed data')
            compressed_bytes += len(part)
            require(compressed_bytes <= spec['gzip_bytes'], 'compressed overflow')
            compressed_hash.update(part)
            pending = part
            while pending:
                checkpoint(expires)
                previous_size = len(pending)
                try:
                    raw = decoder.decompress(pending, min(OUTPUT_CHUNK_BYTES, spec['database_bytes'] - raw_bytes + 1))
                except zlib.error as exc:
                    raise StorageInvalid('invalid gzip stream or CRC') from exc
                require(not decoder.unused_data, 'multiple member or trailing gzip data')
                pending = decoder.unconsumed_tail
                raw_bytes += len(raw)
                require(raw_bytes <= spec['database_bytes'], 'decoded catalog overflow')
                raw_hash.update(raw)
                _write_all(output_fd, raw, expires)
                require(not pending or raw or len(pending) < previous_size, 'decoder made no progress')
        require(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail, 'truncated gzip stream')
        require((compressed_bytes, compressed_hash.hexdigest()) == (spec['gzip_bytes'], spec['gzip_sha256']),
                'compressed hash or size mismatch')
        require((raw_bytes, raw_hash.hexdigest()) == (spec['database_bytes'], spec['database_sha256']),
                'raw catalog hash or size mismatch')
        check_input(archive_path, archive_fd, archive_identity)
        require(file_identity(manifest_path) == manifest_identity, 'storage manifest changed during decode')
        final_output = os.fstat(output_fd)
        require((final_output.st_dev, final_output.st_ino) == (original_output.st_dev, original_output.st_ino)
                and final_output.st_size == spec['database_bytes'], 'materialized output inode or size changed')
        os.fchmod(output_fd, 0o444)
        os.close(output_fd); output_fd = None
        checkpoint(expires)
        os.rename('partial.sqlite3', 'catalog.sqlite3', src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
        final = parent / directory_name / 'catalog.sqlite3'
        info = final.lstat()
        require((info.st_dev, info.st_ino) == (original_output.st_dev, original_output.st_ino)
                and info.st_size == spec['database_bytes'] and stat.S_IMODE(info.st_mode) == 0o444,
                'published materialization identity or mode changed')
        require((parent.lstat().st_dev, parent.lstat().st_ino) == (parent_info.st_dev, parent_info.st_ino),
                'output parent changed during decode')
        checkpoint(expires)
        owner=MaterializedCatalog(final,parent_fd,directory_fd,directory_name,archive_path,
                                  archive_identity,manifest_path,manifest_identity)
        parent_fd=directory_fd=None
        return owner
    except BaseException:
        if output_fd is not None:
            os.close(output_fd); output_fd = None
        if directory_fd is not None:
            for name in ('partial.sqlite3', 'catalog.sqlite3'):
                try:
                    os.unlink(name, dir_fd=directory_fd)
                except FileNotFoundError:
                    pass
        if directory_created:
            current=os.stat(directory_name,dir_fd=parent_fd,follow_symlinks=False)
            require(directory_identity is not None and stat.S_ISDIR(current.st_mode) and
                    (current.st_dev,current.st_ino)==directory_identity,
                    'owned partial directory replaced before cleanup')
            os.rmdir(directory_name, dir_fd=parent_fd)
        raise
    finally:
        os.close(archive_fd)
        if directory_fd is not None:
            os.close(directory_fd)
        if parent_fd is not None:
            os.close(parent_fd)


def materialize_packaged(expected_manifest_sha256,expires):
    """Literal image inputs; no alternate archive, output reuse or raw fallback."""
    started=time.monotonic();outcome='error';owner=None
    try:
        owner=materialize(_PACKAGED_ARCHIVE,_PACKAGED_MANIFEST,
            expected_manifest_sha256=expected_manifest_sha256,
            output_parent=_PACKAGED_OUTPUT_PARENT,expires=expires)
        outcome='complete'
        return owner
    finally:
        try:
            print(json.dumps({'event':'collector_bootstrap_storage','storage':'gzip-single-member',
                              'outcome':outcome,'elapsed_ms':round((time.monotonic()-started)*1000,3)},
                             sort_keys=True),flush=True)
        except BaseException:
            if owner is not None:owner.close()
            raise
