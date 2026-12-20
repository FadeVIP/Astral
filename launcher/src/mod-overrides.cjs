'use strict';
// A player may install their own version of an official mod. Forge refuses to start when two jars declare
// the same modId, and the launcher restores official files before every launch, so without this module an
// updated mod meant a crash on every launch. Rules:
//  - exactly one player jar shares a modId with official jar(s): the player's version wins; the official jar
//    is moved aside (never deleted) and is no longer restored while the player's jar provides that modId;
//  - an official mod renamed to *.jar.disabled stays disabled;
//  - duplicates shipped by the pack itself are left alone (Forge loads them);
//  - any other duplicate (two player jars, launcher-managed mods) only produces a warning naming the files.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto'), yauzl = require('yauzl');
const MOD = /^mods\/[^/\\]+\.jar$/i;
const BACKUP = /^[a-f0-9-]{36}-[^/\\]+\.jar$/i;
const lower = p => p.toLowerCase();

function parseModsToml(text) {
  const ids = []; let inMods = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) { inMods = /^\[\[\s*mods\s*\]\]/.test(line); continue; }
    if (!inMods) continue;
    const m = /^modId\s*=\s*["']([^"']+)["']/.exec(line);
    if (m) ids.push(m[1].toLowerCase());
  }
  return ids;
}
function readEntry(zip, entry, limit) {
  return new Promise(resolve => zip.openReadStream(entry, (error, stream) => {
    if (error) return resolve('');
    const parts = []; let size = 0;
    stream.on('data', chunk => { size += chunk.length; if (size > limit) { stream.destroy(); resolve(''); } else parts.push(chunk); });
    stream.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    stream.on('error', () => resolve(''));
  }));
}
// Unreadable or non-mod jars yield [] and are ignored: an unknown file is never a reason to block the game.
function readModIds(file) {
  return new Promise(resolve => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (error, zip) => {
      if (error) return resolve([]);
      let done = false; const ids = new Set();
      const finish = () => { if (done) return; done = true; clearTimeout(timer); zip.close(); resolve([...ids]); };
      const timer = setTimeout(finish, 5000);
      zip.on('error', finish); zip.on('end', finish);
      zip.on('entry', async entry => {
        if (entry.fileName === 'META-INF/mods.toml' || entry.fileName === 'META-INF/neoforge.mods.toml') {
          for (const id of parseModsToml(await readEntry(zip, entry, 256 * 1024))) ids.add(id);
        } else if (entry.fileName === 'fabric.mod.json') {
          try { const id = JSON.parse(await readEntry(zip, entry, 256 * 1024))?.id; if (typeof id === 'string' && id) ids.add(id.toLowerCase()); } catch {}
        }
        if (!done) zip.readEntry();
      });
      zip.readEntry();
    });
  });
}
async function noLink(p) {
  const stat = await fs.lstat(p).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  if (stat?.isSymbolicLink()) throw Error('Папка модов не должна быть ссылкой.');
  return stat;
}
class ModOverrides {
  constructor(installer, { reader = readModIds } = {}) {
    this.installer = installer; this.reader = reader;
    this.recordFile = path.join(installer.instance, '.mod-overrides.json');
    this.cacheFile = path.join(installer.instance, '.mod-ids.json');
    this.backups = path.join(installer.instance, '.mod-overrides');
  }
  file(relative) { return path.join(this.installer.gameDirectory, ...relative.split('/')); }
  async json(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; } }
  async save(file, value) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file + '.tmp', JSON.stringify(value, null, 2)); await fs.rename(file + '.tmp', file); }
  async record() {
    const value = await this.json(this.recordFile, {});
    const rows = Array.isArray(value?.overrides) ? value.overrides : [];
    return rows.filter(o => o && MOD.test(o.path) && MOD.test(o.by) && Array.isArray(o.modIds) && o.modIds.every(id => typeof id === 'string') && (o.backup === null || BACKUP.test(o.backup || '')));
  }
  async cache() {
    const value = await this.json(this.cacheFile, {});
    return { files: value?.files && typeof value.files === 'object' ? value.files : {}, official: value?.official && typeof value.official === 'object' ? value.official : {} };
  }
  async jars() {
    const folder = path.join(this.installer.gameDirectory, 'mods');
    await noLink(this.installer.gameDirectory); await noLink(folder);
    const list = [];
    for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(e => { if (e.code === 'ENOENT') return []; throw e; })) {
      if (entry.isFile() && /\.jar$/i.test(entry.name)) list.push('mods/' + entry.name);
    }
    return list;
  }
  async ids(relative, cache) {
    const stat = await fs.stat(this.file(relative)).catch(() => null);
    if (!stat) return [];
    const hit = cache.files[lower(relative)];
    if (hit && hit.size === stat.size && hit.mtime === stat.mtimeMs && Array.isArray(hit.ids)) return hit.ids;
    const ids = await this.reader(this.file(relative));
    cache.files[lower(relative)] = { size: stat.size, mtime: stat.mtimeMs, ids };
    return ids;
  }
  // Before repair: decide which official files must not be restored.
  async prepare(official) {
    const cache = await this.cache(), keep = [], exclude = new Set(), notes = [];
    const exists = async rel => !!await fs.stat(this.file(rel)).catch(() => null);
    for (const o of await this.record()) {
      const valid = await exists(o.by) && (await this.ids(o.by, cache)).some(id => o.modIds.includes(id));
      if (valid) { keep.push(o); exclude.add(lower(o.path)); continue; }
      // The player's version is gone: put the official jar back so no download is needed.
      if (o.backup && !await exists(o.path)) {
        const saved = path.join(this.backups, o.backup);
        if (await fs.stat(saved).catch(() => null)) { await fs.mkdir(path.dirname(this.file(o.path)), { recursive: true }); await fs.rename(saved, this.file(o.path)); }
      }
    }
    const present = await this.jars(), players = present.filter(p => !official.has(lower(p)));
    for (const rel of official) {
      if (!MOD.test(rel) || exclude.has(rel) || await exists(rel)) continue;
      if (await fs.stat(this.file(rel) + '.disabled').catch(() => null)) { exclude.add(rel); notes.push('Мод ' + path.basename(rel) + ' отключён вами (.disabled) — лаунчер его не возвращает.'); continue; }
      // A known official mod deleted in favour of the player's own version: skip the restore (and its download).
      const known = cache.official[rel];
      if (!Array.isArray(known) || !known.length) continue;
      for (const by of players) {
        if (!(await this.ids(by, cache)).some(id => known.includes(id))) continue;
        keep.push({ path: rel, modIds: known, by, backup: null, at: new Date().toISOString() }); exclude.add(rel);
        break;
      }
    }
    await this.save(this.recordFile, { schema: 1, overrides: keep });
    await this.save(this.cacheFile, cache);
    return { exclude, notes };
  }
  // Before launch: resolve duplicates left in mods/.
  async resolve(official, protectedPaths = new Set()) {
    const cache = await this.cache(), files = await this.jars(), ids = new Map(), byId = new Map();
    for (const rel of files) {
      const list = await this.ids(rel, cache); ids.set(rel, list);
      if (official.has(lower(rel)) && list.length) cache.official[lower(rel)] = list;
      for (const id of list) byId.set(id, [...(byId.get(id) || []), rel]);
    }
    const record = await this.record(), notes = [], handled = new Set();
    try {
      for (const [id, list] of byId) {
        const live = list.filter(f => !handled.has(f));
        if (live.length < 2) continue;
        const off = live.filter(f => official.has(lower(f))), mine = live.filter(f => !official.has(lower(f)));
        // Packs may ship several versions of one mod and Forge loads them, so this is never a launch blocker.
        if (!mine.length) continue;
        if (mine.length !== 1 || !off.length || off.some(f => protectedPaths.has(lower(f)))) {
          // Ambiguous: leave every file in place and let Forge decide, but tell the player where to look if it crashes.
          live.forEach(f => handled.add(f));
          notes.push('В папке mods несколько версий мода «' + id + '»: ' + live.map(f => path.basename(f)).join(', ') + '. Если игра не запустится, удалите лишние.');
          continue;
        }
        for (const f of off) {
          const backup = crypto.randomUUID() + '-' + path.basename(f);
          await fs.mkdir(this.backups, { recursive: true }); await noLink(this.backups);
          await fs.rename(this.file(f), path.join(this.backups, backup));
          record.push({ path: f, modIds: ids.get(f), by: mine[0], backup, at: new Date().toISOString() });
          handled.add(f);
          notes.push('Используется ваша версия мода «' + id + '» (' + path.basename(mine[0]) + '), официальная ' + path.basename(f) + ' отключена. На сервер с официальной версией может не пустить.');
        }
      }
    } finally {
      await this.save(this.recordFile, { schema: 1, overrides: record });
      await this.save(this.cacheFile, cache);
    }
    return notes;
  }
}
module.exports = { ModOverrides, readModIds, parseModsToml };
