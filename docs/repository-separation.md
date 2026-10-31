# Independent private Pot repository

The source destination is the private GitHub repository `pengxu9-rgb/pot`. The runtime target is `pot.pivota.cc`, backed by existing `pot-beta-app` and `pot-beta` services. The public Creator repository and service remain separate and unchanged by this extraction.

The reviewed Pot frontend dependency closure and commerce runtime were copied without their original Git histories. Non-Pot account, merchant, checkout, community and operations routes were excluded. The root layout and landing page now belong to Pot. Internal route segments and the image's `creator/` directory name remain stable for compatibility.

The functional card, seller, certificate, quota, refresh, handoff and disabled-purchase checks are retained. Creator-specific release-routing tests and its deployment classifier were removed because this repository has no Creator deployment. The new CI checks both languages from the same commit, the real synthetic seller-to-BNS pair and a network-isolated runtime image. CI uses read-only repository permissions and has no cloud authentication or deployment step.

`docs/extraction-manifest.json` records the inherited source hashes. Bootstrap changes consist of the Pot root pages/configuration, package identity, a one-repository image composer, CI, documentation and removal of unused payment SDK dependencies. Catalog data, images, credentials and account/deployment configuration were not copied.

A code merge is distinct from deployment. Private staging was already promoted to the reviewed certificate-evidence image before extraction. The first image built from this new repository must be qualified and explicitly promoted; creating or merging this repository does not silently replace that running image.

The inherited release controller intentionally accepts only its strict provider-off profile. It refuses the existing separately approved SNKRDUNK read-only staging configuration rather than weakening checks automatically. The current read-only staging rollout therefore remains an external reviewed operator operation. Do not edit service access, OAuth, IAM, provider credentials or runtime flags merely to make the generic controller accept a target.
