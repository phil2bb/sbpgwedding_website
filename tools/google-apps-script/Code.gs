/**
 * Wedding photo uploads -> Google Drive (no login for guests).
 *
 * SETUP (one time):
 *   1. Go to https://script.google.com  ->  New project.
 *   2. Delete everything in Code.gs and paste this whole file in. Save.
 *   3. Deploy -> New deployment -> gear icon -> "Web app".
 *        Execute as:      Me
 *        Who has access:  Anyone
 *      Click Deploy, then "Authorize access" and allow it to use your Drive.
 *      (Google may warn "Google hasn't verified this app" - click Advanced ->
 *       "Go to <project> (unsafe)". It's your own script, so that's expected.)
 *   4. Copy the "Web app" URL (ends in /exec) and put it in
 *      share/index.html  ->  data-upload-endpoint="..."
 *
 * Photos are saved to a Drive folder called FOLDER_NAME (created automatically),
 * with one sub-folder per guest name.
 *
 * If you change this code later: Deploy -> Manage deployments -> pencil icon ->
 * Version: "New version" -> Deploy. (That keeps the same URL.)
 *
 * GUEST GALLERY: GET <web app URL>?action=list returns the uploaded photos/videos
 * for the "From Our Guests" tab on gallery/. The first call makes the upload
 * folder viewable by anyone with the link (needed so the site can show them).
 * To hide a photo from the site: delete it, or move it into a sub-folder named
 * "Hidden" inside the upload folder. Changes show up within CACHE_SECONDS.
 */

const FOLDER_NAME = "Wedding Guest Uploads";
// Optional: paste a specific Drive folder ID here instead (from its URL).
const FOLDER_ID = "1J46xns1RwnUS8m_9y3uZNMOrLVinZxmZ";
// Must match data-upload-key in share/index.html. Stops random bots, not a password.
const UPLOAD_KEY = "sbpg-2026-07-31";
// Apps Script accepts ~50 MB per request; base64 adds a third, so ~36 MB per file.
const MAX_BYTES = 36 * 1024 * 1024;

const OK_EXT = ["jpg", "jpeg", "png", "heic", "heif", "webp", "gif", "tif", "tiff", "dng",
                "mp4", "mov", "m4v", "3gp", "avi", "webm"];

// How long the guest-photo list is cached (an upload clears it immediately).
const CACHE_SECONDS = 300;
const HIDDEN_FOLDER = "hidden";

function doGet(e) {
  const action = e && e.parameter && e.parameter.action;
  if (action === "list") {
    try {
      return json_({ ok: true, photos: listPhotos_() });
    } catch (err) {
      return json_({ ok: false, error: String(err && err.message || err) });
    }
  }
  return json_({ ok: true, service: "wedding-uploads", folder: rootFolder_().getName() });
}

function listPhotos_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get("list");
  if (hit) return JSON.parse(hit);

  const root = rootFolder_();
  ensurePublic_(root);
  const out = [];
  collect_(root, "", out);
  const folders = root.getFolders();
  while (folders.hasNext()) {
    const f = folders.next();
    if (f.getName().trim().toLowerCase() === HIDDEN_FOLDER || f.isTrashed()) continue;
    collect_(f, f.getName(), out);
  }
  out.sort(function (a, b) { return b.t - a.t; }); // newest first

  const text = JSON.stringify(out);
  try { cache.put("list", text, CACHE_SECONDS); } catch (err) { /* >100KB: skip caching */ }
  return out;
}

function collect_(folder, guest, out) {
  const files = folder.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    if (file.isTrashed()) continue;
    const type = file.getMimeType() || "";
    const isVideo = type.indexOf("video/") === 0;
    if (!isVideo && type.indexOf("image/") !== 0) continue;
    out.push({ id: file.getId(), by: guest, video: isVideo, t: file.getDateCreated().getTime() });
  }
}

// Files inherit link sharing from the folder, so this covers past and future uploads.
function ensurePublic_(folder) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty("publicFolder") === folder.getId()) return;
  if (folder.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK) {
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }
  props.setProperty("publicFolder", folder.getId());
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.key !== UPLOAD_KEY) return json_({ ok: false, error: "Not allowed" });

    const guest = clean_(body.name).slice(0, 60) || "Guest";
    const filename = clean_(body.filename).slice(0, 120) || "upload";
    const type = String(body.mimeType || "");
    const ext = (filename.split(".").pop() || "").toLowerCase();
    if (!(type.indexOf("image/") === 0 || type.indexOf("video/") === 0 || OK_EXT.indexOf(ext) >= 0)) {
      return json_({ ok: false, error: "Only photos and videos can be uploaded" });
    }

    const bytes = Utilities.base64Decode(String(body.data || ""));
    if (!bytes.length) return json_({ ok: false, error: "Empty file" });
    if (bytes.length > MAX_BYTES) return json_({ ok: false, error: "File is too large" });

    const folder = guestFolder_(guest);
    const blob = Utilities.newBlob(bytes, type || "application/octet-stream", guest + " - " + filename);
    const file = folder.createFile(blob);
    CacheService.getScriptCache().remove("list");
    return json_({ ok: true, id: file.getId() });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function rootFolder_() {
  if (FOLDER_ID) return DriveApp.getFolderById(FOLDER_ID);
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty("folderId");
  if (saved) {
    try { return DriveApp.getFolderById(saved); } catch (e) { /* deleted - recreate */ }
  }
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
  props.setProperty("folderId", folder.getId());
  return folder;
}

function guestFolder_(guest) {
  // lock so two uploads at once don't create two folders for the same guest
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const root = rootFolder_();
    const it = root.getFoldersByName(guest);
    return it.hasNext() ? it.next() : root.createFolder(guest);
  } finally {
    lock.releaseLock();
  }
}

function clean_(s) {
  return String(s || "").replace(/[\\\/:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim();
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
