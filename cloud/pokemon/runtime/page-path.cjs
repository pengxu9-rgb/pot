"use strict";
const pagePattern=/^\/creator\/pokemon-collector(?:\/(?:shopper|saved|collection|compare|watchlist|coverage|ebay|card\/[^/]+))?$/;
module.exports={pagePathAllowed:pathname=>typeof pathname==="string"&&pagePattern.test(pathname)};
