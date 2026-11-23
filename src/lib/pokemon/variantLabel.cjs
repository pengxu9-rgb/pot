'use strict';

// A catalog variant code ("holo_shadowless_1st_edition", "reverse_masterball") in words a collector reads. Display
// only: matching, refusals and every other rule keep using the code itself. An unknown word is kept as it is, so the
// label never claims a printing the code does not name.
const WORDS = {
  normal: 'Non-holo', holo: 'Holo', reverse: 'Reverse holo', standard: 'Standard',
  pokeball: 'Poké Ball', masterball: 'Master Ball', unlimited: 'Unlimited', shadowless: 'Shadowless',
  edition: 'Edition', pokemon: 'Pokémon', mcdonalds: 'McDonald’s',
};

function variantLabel(code) {
  if (typeof code !== 'string' || !code.trim()) return 'Not reported';
  // A printing the catalog has not confirmed yet, whatever detail follows ("unverified_multi_record").
  if (/^unverified(?:_|$)/.test(code)) return 'Not yet confirmed';
  // An unexpected shape is still shown, never hidden: spaces for underscores, nothing else changed.
  if (!/^[a-z0-9_]{1,64}$/.test(code)) return code.slice(0, 64).replaceAll('_', ' ');
  // Whole phrases first ("_" is a word character, so boundaries are spelled out). Mirror patterns read as one name.
  const phrased = code
    .replace(/^reverse_pokeball(?=_|$)/, 'Poké Ball mirror')
    .replace(/^reverse_masterball(?=_|$)/, 'Master Ball mirror')
    .replace(/(^|_)1st_edition(?=_|$)/, '$11st Edition')
    .replace(/(^|_)(\d{4})_(\d{4})_copyright(?=_|$)/, '$1$2–$3 copyright');
  const label = phrased.split('_').filter(Boolean).map(word => WORDS[word] || word).join(' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

module.exports = {variantLabel};
