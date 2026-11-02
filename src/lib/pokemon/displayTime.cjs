"use strict";
// One clock for every Pot surface: the viewer's own time zone, named on screen.
// Chat, listings, history and certificate records must never show two zones.
function absoluteTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Time unreported";
  return new Intl.DateTimeFormat("en-GB", {month:"short", day:"numeric", hour:"2-digit", minute:"2-digit", timeZoneName:"short"}).format(date);
}
// Past observations only. Future deadlines keep the absolute form.
function relativeTime(value, now = Date.now()) {
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return "Time unreported";
  const seconds = Math.round((now - at) / 1000);
  if (seconds < 0) return absoluteTime(value);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : absoluteTime(value);
}
module.exports = {absoluteTime, relativeTime};
