"use strict";

const path = require("node:path");
const { previewOrigin } = require("../demoGuard.cjs");
const { syntheticEnabled } = require("../syntheticDemo.cjs");

const tenants = {
  studio: { name: "Indigo Card Club", recommender: "Indigo’s collecting desk", accent: "indigo",
    catalogs: ["pot_fixture"], capabilities: ["discover", "select", "save"] },
  archive: { name: "Juniper Card Archive", recommender: "Juniper’s catalog desk", accent: "juniper",
    catalogs: ["pot_fixture"], capabilities: ["discover"] },
};

function config(env = process.env) {
  const tenant = env.POT_DECISION_FIXTURE_TENANT || "studio";
  const origin = previewOrigin(env);
  if (!origin || !syntheticEnabled(env) || env.POT_DECISION_FIXTURE_ENABLED !== "true" ||
      env.POKEMON_CREATOR_BETA_MODE === "true" || !Object.hasOwn(tenants, tenant) ||
      !path.isAbsolute(env.POT_DECISION_FIXTURE_STORAGE || "")) return null;
  return { tenant, brand: tenants[tenant], origin, directory: env.POT_DECISION_FIXTURE_STORAGE };
}

module.exports = { config, tenants };
