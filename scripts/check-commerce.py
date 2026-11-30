"""Run the inherited isolated acceptance groups with synthetic transports only."""
import ipaddress
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import unittest

repository = pathlib.Path(__file__).resolve().parents[1]
root=repository/"commerce-backend"
groups=[
"collector_journey",
"marketplace_sources marketplace_crawl marketplace_query marketplace_browser commerce_loop commerce_service psa_cert commerce_psa provider_smoke provider_smoke_psa bounded_buyship bns_errors bns_url_preview bns_relay bns_request_limit bns_sandbox_order sandbox_order_review",
"ebay_official ebay_immutable_seller ebay_price_pilot ebay_commerce_integration ebay_service_configuration marketplace_connections listing_evidence grade_evidence seller_evidence snkr_evidence_chain commerce_catalog_artifact",
"ebay_runtime_cache ebay_deletion_sql ebay_authority_guard ebay_authority_parallel ebay_firestore_guard ebay_shared_guard ebay_memory_guard ebay_browse_deletion_hooks core ingestion_worker offer_comparison",
"live_offer_pilot research_budget",
"bns_printing_identity adversary_source_fixes",
"image_coverage cohort_coverage offer_coverage",
"psa_strategy certificate_journey review_regressions",
]

def offline_group(names):
    """Install the deny guard in each isolated Python test process."""
    attempts = []
    connect = socket.socket.connect
    connect_ex = socket.socket.connect_ex
    lookup = socket.getaddrinfo

    def local(host):
        if host == "localhost":
            return True
        try:
            return ipaddress.ip_address(host).is_loopback
        except (ValueError, TypeError):
            return False

    def checked_connect(self, address):
        if not isinstance(address, tuple) or not local(address[0]):
            attempts.append("connect")
            raise RuntimeError("offline_external_network_denied")
        return connect(self, address)

    def checked_connect_ex(self, address):
        if not isinstance(address, tuple) or not local(address[0]):
            attempts.append("connect_ex")
            raise RuntimeError("offline_external_network_denied")
        return connect_ex(self, address)

    def checked_lookup(host, *args, **kwargs):
        if not local(host):
            attempts.append("dns")
            raise RuntimeError("offline_external_network_denied")
        return lookup(host, *args, **kwargs)

    socket.socket.connect = checked_connect
    socket.socket.connect_ex = checked_connect_ex
    socket.getaddrinfo = checked_lookup
    # The script directory replaces cwd on sys.path when launched by pathname.
    sys.path.insert(0, str(root))
    suite = unittest.defaultTestLoader.loadTestsFromNames(["tests.test_" + name for name in names])
    result = unittest.TextTestRunner(verbosity=1).run(suite)
    print("offline external network attempts:", len(attempts), flush=True)
    return 0 if result.wasSuccessful() and not attempts else 1


def main():
    if sys.argv[1:2] == ["--offline-group"]:
        return offline_group(sys.argv[2:])
    if len(sys.argv) != 1:
        raise SystemExit("usage: check-commerce.py")
    # The cross-language DTO test expects the same creator/ code layout as the
    # composed image. Point at this checkout's actual files; never copy a fixture
    # implementation or skip this boundary in CI.
    with tempfile.TemporaryDirectory(prefix="pot-contract-test-") as directory:
        (pathlib.Path(directory)/"creator").symlink_to(repository, target_is_directory=True)
        os.environ["POT_FRONTEND_CONTRACT_ROOT"] = directory
        for group in groups:
            print("commerce offline group:", group, flush=True)
            subprocess.run([sys.executable,"-B",str(pathlib.Path(__file__).resolve()),
                            "--offline-group",*group.split()],cwd=root,check=True)
    subprocess.run(["node","--require",str(repository/"tests/helpers/offline-network-guard.cjs"),
                    "--test","integrations/browser/renderPublicPage.test.cjs"],cwd=root,check=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
