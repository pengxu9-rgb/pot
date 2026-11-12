"""Build/smoke locally with a cached pinned base; never pull, publish or deploy.

The configured Docker endpoint must be a local Unix socket. An approved existing
daemon and cached linux/amd64 base are prerequisites, not provisioned here.
"""
import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from urllib.parse import urlsplit

ROOT = pathlib.Path(__file__).resolve().parents[1]
FILES = ['src/lib/pokemon/googleObjectBackend.cjs', 'src/lib/pokemon/ebayDeletion.cjs',
         'src/lib/pokemon/ebayDeletionStore.cjs', 'src/lib/pokemon/ebayDeletionScope.cjs',
         'src/lib/pokemon/ebayStateProvenance.cjs',
         'src/lib/pokemon/conversationNavigation.cjs',
         'src/lib/pokemon/ebayDeletionAuthority.cjs', 'src/lib/pokemon/ebayNotificationFence.cjs', 'src/lib/pokemon/ebayFirestoreDeletion.cjs', 'src/lib/pokemon/ebayDeletionRuntime.cjs',
         'cloud/ebay-deletion/service.cjs', 'cloud/ebay-deletion/firestore-service.cjs',
         'cloud/ebay-deletion/admin.cjs', 'cloud/ebay-deletion/Dockerfile']
BASE_METADATA = '{"id":{{json .Id}},"os":{{json .Os}},"arch":{{json .Architecture}}}'


def default_cmd_smoke(command, image, child_env):
    """Start the unchanged image CMD, without fixtures, mounts or provider access."""
    configured = json.loads(subprocess.check_output(
        command + ['image', 'inspect', image, '--format', '{{json .Config.Cmd}}'],
        env=child_env, text=True, stderr=subprocess.DEVNULL, timeout=10))
    if configured != ['node', 'cloud/ebay-deletion/service.cjs']:
        raise ValueError('unexpected receiver command')
    name = 'pot-ebay-cmd-' + uuid.uuid4().hex[:12]
    environment = {
        'EBAY_DELETION_ENDPOINT': 'https://synthetic.example.test/api/ebay/marketplace-account-deletion',
        'EBAY_DELETION_VERIFICATION_TOKEN': 'synthetic-verification-token-00000000',
        'EBAY_DELETION_HASH_KEY': 'synthetic-hmac-key-000000000000000000',
        'EBAY_DELETION_QUEUE_BUCKET': 'pivota-prod-pot-ebay-deletion-388293626878',
        'EBAY_DELETION_AUTHORITY_DRIVER': 'firestore',
        'EBAY_DELETION_FIRESTORE_DATABASE': 'projects/pivota-prod/databases/pot-ebay-deletion',
        'K_SERVICE': 'synthetic-receiver',
    }
    probe = """(async()=>{
      const assert=require('node:assert/strict'),{createHash}=require('node:crypto');
      const url='http://127.0.0.1:8080/api/ebay/marketplace-account-deletion';
      const good=await fetch(url+'?challenge_code=default-smoke',{signal:AbortSignal.timeout(1200)});
      assert.equal(good.status,200);
      assert.equal((await good.json()).challengeResponse,createHash('sha256').update(
        'default-smoke'+process.env.EBAY_DELETION_VERIFICATION_TOKEN+process.env.EBAY_DELETION_ENDPOINT).digest('hex'));
      const bad=await fetch(url+'?challenge_code=',{signal:AbortSignal.timeout(1200)});
      assert.equal(bad.status,400);
      console.log(JSON.stringify({passed:true,default_cmd:true,challenge:true,bad_parameters:true}));
    })().catch(()=>{process.exitCode=1;});"""
    run = command + ['run', '--detach', '--rm', '--pull=never', '--platform', 'linux/amd64',
                     '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt',
                     'no-new-privileges', '--memory', '256m', '--cpus', '1', '--pids-limit', '32',
                     '--name', name]
    for key, value in environment.items():
        run += ['--env', key + '=' + value]
    run.append(image)  # No command/entrypoint override or NODE_OPTIONS.
    try:
        subprocess.run(run, env=child_env, check=True, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=15)
        until = time.monotonic() + 15
        while time.monotonic() < until:
            result = subprocess.run(command + ['exec', name, 'node', '-e', probe],
                                    env=child_env, capture_output=True, text=True, timeout=5)
            if result.returncode == 0:
                if json.loads(result.stdout) != {'passed': True, 'default_cmd': True,
                                                'challenge': True, 'bad_parameters': True}:
                    raise ValueError('invalid command smoke result')
                return
            time.sleep(0.1)
        raise ValueError('receiver command did not become healthy')
    finally:
        subprocess.run(command + ['rm', '--force', name], env=child_env,
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)


def local_socket(value):
    if not isinstance(value, str) or not value.startswith('unix:///') or re.search(r'[\s\x00-\x1f\x7f%]', value):
        return False
    parsed = urlsplit(value)
    return (parsed.scheme == 'unix' and not parsed.netloc and not parsed.query and not parsed.fragment
            and parsed.path.startswith('/') and not parsed.path.startswith('//')
            and parsed.path != '/' and '..' not in pathlib.PurePosixPath(parsed.path).parts)


def pinned_base():
    dockerfile = (ROOT / 'cloud/ebay-deletion/Dockerfile').read_text()
    bases = re.findall(r'^ARG NODE_IMAGE=(node@sha256:[a-f0-9]{64})$', dockerfile, re.M)
    from_lines = re.findall(r'^FROM\s+(.+)$', dockerfile, re.M)
    if len(bases) != 1 or from_lines != ['${NODE_IMAGE}']:
        raise ValueError('invalid pinned base configuration')
    return bases[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=pathlib.Path, required=True)
    args = parser.parse_args()
    digest = hashlib.sha256()
    for name in FILES:
        digest.update(name.encode())
        digest.update((ROOT / name).read_bytes())
    digest = digest.hexdigest()
    image = 'pot-ebay-deletion-local:' + digest[:16]
    result = {'source_sha256': digest, 'image_tag': image, 'container_build': 'not_run',
              'container_smoke': 'not_run', 'container_default_cmd': 'not_run',
              'deployment_performed': False}
    stage = 'preflight'

    def blocked(reason):
        result['blocker'] = reason
        return 2

    try:
        docker = shutil.which('docker')
        if not docker:
            return blocked('CONTAINER_RUNTIME_UNAVAILABLE')
        host_override = os.environ.get('DOCKER_HOST')
        if host_override and not local_socket(host_override):
            return blocked('CONTAINER_REMOTE_ENDPOINT_NOT_ALLOWED')
        # This reads context metadata only. Never print endpoint or CLI errors.
        inspected = subprocess.check_output(
            [docker, 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'],
            stderr=subprocess.DEVNULL, text=True, timeout=10)
        context_host = json.loads(inspected)
        if not local_socket(context_host):
            return blocked('CONTAINER_REMOTE_ENDPOINT_NOT_ALLOWED')
        endpoint = context_host if os.environ.get('DOCKER_CONTEXT') else host_override or context_host
        # Pin the endpoint rather than allowing a context change between checks
        # and build/run. Force the daemon-local builder; inherited remote Buildx
        # or BuildKit configuration must not dispatch work elsewhere.
        child_env = dict(os.environ)
        for name in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH',
                     'BUILDX_BUILDER', 'BUILDKIT_HOST', 'BUILDX_CONFIG', 'DOCKER_DEFAULT_PLATFORM'):
            child_env.pop(name, None)
        child_env['DOCKER_BUILDKIT'] = '0'
        command = [docker, '--host', endpoint]
        result['endpoint_type'] = 'local_unix_socket'
        if subprocess.run(command + ['info'], env=child_env, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, timeout=10).returncode:
            return blocked('CONTAINER_DAEMON_UNAVAILABLE')
        try:
            base = pinned_base()
        except ValueError:
            return blocked('CONTAINER_BASE_PIN_INVALID')
        result['base_image_reference'] = base
        cached = subprocess.run(command + ['image', 'inspect', base, '--format', BASE_METADATA],
                                env=child_env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True, timeout=10)
        if cached.returncode:
            return blocked('BASE_IMAGE_NOT_CACHED')
        metadata = json.loads(cached.stdout)
        if (not isinstance(metadata, dict) or not isinstance(metadata.get('id'), str)
                or not re.fullmatch(r'sha256:[a-f0-9]{64}', metadata['id'])):
            return blocked('CONTAINER_BASE_METADATA_INVALID')
        if metadata.get('os') != 'linux' or metadata.get('arch') != 'amd64':
            return blocked('BASE_IMAGE_PLATFORM_NOT_CACHED')
        result['base_image_id'] = metadata['id']
        with tempfile.TemporaryDirectory(prefix='pot-ebay-image-') as directory:
            context = pathlib.Path(directory)
            for name in FILES:
                target = context / ('Dockerfile' if name.endswith('/Dockerfile') else name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((ROOT / name).read_bytes())
            stage = 'build'
            # The inspected immutable local ID avoids tag/manifest resolution or
            # allowing inherited NODE_IMAGE to select a different/missing base.
            subprocess.run(command + ['build', '--platform', 'linux/amd64', '--network', 'none',
                           '--pull=false', '--build-arg', 'NODE_IMAGE=' + metadata['id'],
                           '--tag', image, str(context)], env=child_env, check=True, timeout=600)
            result['container_build'] = 'passed'
            stage = 'image_inspect'
            result['image_id'] = subprocess.check_output(
                command + ['image', 'inspect', image, '--format', '{{.Id}}'], env=child_env,
                stderr=subprocess.DEVNULL, text=True, timeout=10).strip()
            if not re.fullmatch(r'sha256:[a-f0-9]{64}', result['image_id']):
                raise ValueError('invalid built image identity')
            stage = 'default_cmd'
            default_cmd_smoke(command, result['image_id'], child_env)
            result['container_default_cmd'] = 'passed'
            stage = 'smoke'
            for smoke_program in ['smoke.cjs', 'firestore-smoke.cjs']:
                subprocess.run(command + ['run', '--rm', '--pull=never', '--platform', 'linux/amd64', '--network', 'none',
                           '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                           '--memory', '512m', '--cpus', '1', '--pids-limit', '64',
                           '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m', '--mount',
                           'type=bind,src=' + str(ROOT / 'tests') + ',dst=/fixtures,readonly', '--mount',
                           'type=bind,src=' + str(ROOT / 'cloud/ebay-deletion/approval/alerts.json') + ',dst=/alert-config.json,readonly',
                           '--env', 'POT_EBAY_ALERT_CONFIG=/alert-config.json', '--env',
                           'POT_EBAY_SERVICE_ENTRY=/app/cloud/ebay-deletion/service.cjs',
                           '--entrypoint', 'node', result['image_id'], '/fixtures/ebay-smoke/' + smoke_program],
                               env=child_env, check=True, timeout=120)
            result['container_smoke'] = 'passed'
            return 0
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ValueError, OSError):
        if stage == 'preflight':
            return blocked('CONTAINER_PREFLIGHT_FAILED')
        if stage == 'build':
            result['container_build'] = 'failed'
        if stage == 'smoke':
            result['container_smoke'] = 'failed'
        if stage == 'default_cmd':
            result['container_default_cmd'] = 'failed'
        result['blocker'] = 'CONTAINER_BUILD_OR_SMOKE_FAILED'
        return 1
    finally:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result, indent=2) + '\n')
        print(json.dumps(result))


if __name__ == '__main__':
    raise SystemExit(main())
