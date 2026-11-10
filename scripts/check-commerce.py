"""Run the inherited isolated acceptance groups with synthetic transports only."""
import pathlib, subprocess, sys
root=pathlib.Path(__file__).resolve().parents[1]/"commerce-backend"
groups=[
"collector_journey",
"marketplace_sources marketplace_crawl marketplace_browser commerce_loop commerce_service psa_cert commerce_psa provider_smoke provider_smoke_psa bounded_buyship bns_errors bns_url_preview",
"ebay_official ebay_price_pilot ebay_commerce_integration ebay_service_configuration marketplace_connections listing_evidence grade_evidence seller_evidence snkr_evidence_chain commerce_catalog_artifact external_candidate",
"live_offer_pilot research_budget",
"bns_printing_identity adversary_source_fixes",
"image_coverage cohort_coverage offer_coverage",
"psa_strategy certificate_journey review_regressions",
]
for group in groups:
    subprocess.run([sys.executable,"-B","-m","unittest",*["tests.test_"+name for name in group.split()],"-q"],cwd=root,check=True)
subprocess.run(["node","--test","integrations/browser/renderPublicPage.test.cjs"],cwd=root,check=True)
